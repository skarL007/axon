// "Axon Servidor.exe": assistente de criacao, instalador e lancador do Axon Servidor no Windows.
//
// Fica na raiz do pacote (ao lado de imagens\ e scripts\). Ao abrir:
//   1. Se o servidor ja estiver instalado e o painel respondendo, abre instantaneamente
//      a tela "Servidor ja no ar" com o link atual, atalhos e bandeja do sistema.
//   2. Na primeira vez, exibe o assistente guiado de 3 passos (Identidade/Privacidade,
//      Acesso/Qualidade recomendada pelo hardware/Disco, e Pre-voo automatico).
//   3. Instala na pasta escolhida, grava as preferencias em axon.conf, cria atalhos e
//      liga o servidor (scripts\Axon.ps1 -Gui) acompanhando ETAPA=N/M:label em barra continua.
//   4. Mantem icone opcional na bandeja do sistema (NotifyIcon) com menu completo.
// Argumentos: --painel (abre o painel; liga o servidor antes se precisar),
//             --atualizar (baixa e instala nova versao com backup SQLite + rollback),
//             --desligar.
// Compilado por montar.ps1 com o csc do .NET Framework 4 (C# 5 estrito).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Axon Servidor")]
[assembly: AssemblyProduct("Axon Servidor")]
[assembly: AssemblyDescription("Instala, configura e gerencia o seu servidor Axon")]
[assembly: AssemblyVersion("1.8.14.0")]
[assembly: AssemblyFileVersion("1.8.14.0")]

/// <summary>
/// Versao real do Windows. Environment.OSVersion mente sem manifesto de
/// compatibilidade: no Windows 10 e 11 devolve 6.2.9200 (Windows 8). O
/// RtlGetVersion do ntdll nao passa por essa compatibilidade.
/// </summary>
internal static class VersaoWindows
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct OsVersionInfoEx
    {
        public int Tamanho, Maior, Menor, Build, Plataforma;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string ServicePack;
        public short SpMaior, SpMenor, Suite;
        public byte Produto, Reservado;
    }

    [DllImport("ntdll.dll")] private static extern int RtlGetVersion(ref OsVersionInfoEx info);

    public static Version Real()
    {
        try
        {
            var info = new OsVersionInfoEx { Tamanho = Marshal.SizeOf(typeof(OsVersionInfoEx)) };
            if (RtlGetVersion(ref info) == 0 && info.Maior > 0)
                return new Version(info.Maior, info.Menor, info.Build);
        }
        catch { }
        return Environment.OSVersion.Version;
    }
}

/// <summary>
/// Le memoria RAM total via kernel32.dll (GlobalMemoryStatusEx) para recomendar
/// a qualidade de transmissao adequada ao hardware do computador.
/// </summary>
internal static class HardwarePc
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    private struct MemoryStatusEx
    {
        public uint dwLength;
        public uint dwMemoryLoad;
        public ulong ullTotalPhys;
        public ulong ullAvailPhys;
        public ulong ullTotalPageFile;
        public ulong ullAvailPageFile;
        public ulong ullTotalVirtual;
        public ulong ullAvailVirtual;
        public ulong ullAvailExtendedVirtual;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalMemoryStatusEx(ref MemoryStatusEx lpBuffer);

    public static int RamTotalGb()
    {
        try
        {
            var mem = new MemoryStatusEx { dwLength = (uint)Marshal.SizeOf(typeof(MemoryStatusEx)) };
            if (GlobalMemoryStatusEx(ref mem) && mem.ullTotalPhys > 0)
                return (int)Math.Max(1, Math.Round((double)mem.ullTotalPhys / (1024.0 * 1024.0 * 1024.0)));
        }
        catch { }
        return 8;
    }

    public static int NucleosCpu()
    {
        return Math.Max(1, Environment.ProcessorCount);
    }

    public static string QualidadeRecomendada()
    {
        int ram = RamTotalGb();
        int cpu = NucleosCpu();
        if (ram >= 16 && cpu >= 6) return "alta";
        if (ram >= 8 && cpu >= 4) return "media";
        return "baixa";
    }

    public static string RotuloQualidade(string chave)
    {
        if (chave == "alta") return "Máxima · 1440p · 14 Mbit/s";
        if (chave == "baixa") return "Leve · 720p · 4 Mbit/s";
        return "Equilibrado · 1080p · 8 Mbit/s";
    }
}

internal static class Programa
{
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();

    [STAThread]
    private static int Main(string[] args)
    {
        try { SetProcessDPIAware(); } catch { }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string modo = args.Length > 0 ? args[0].ToLowerInvariant() : "";

        if (modo == "--painel")
        {
            // Servidor ja ligado: so abre o painel, sem janela nenhuma.
            string url = Instalacao.UrlDoPainel(Instalacao.PastaDoExe());
            if (url == null)
            {
                string inst = Instalacao.PastaInstalada();
                if (inst != null) url = Instalacao.UrlDoPainel(inst);
            }
            if (url != null && Instalacao.PortaAberta(Instalacao.PortaDaUrl(url, 8095)))
            {
                Instalacao.AbreNavegador(url);
                return 0;
            }
        }
        using (var janela = new Janela(modo))
        {
            Application.Run(janela);
            return janela.CodigoSaida;
        }
    }
}

internal static class Cores
{
    // Paleta Obsidian alinhada ao Axon web e painel admin
    public static readonly Color Fundo = Color.FromArgb(9, 12, 17);          // #090C11
    public static readonly Color Cartao = Color.FromArgb(16, 21, 30);        // #10151E
    public static readonly Color Superficie = Color.FromArgb(21, 28, 40);    // #151C28
    public static readonly Color Borda = Color.FromArgb(34, 45, 61);         // #222D3D
    public static readonly Color Texto = Color.FromArgb(232, 238, 245);      // #E8EEF5
    public static readonly Color Fraco = Color.FromArgb(142, 157, 176);      // #8E9DB0
    public static readonly Color Ciano = Color.FromArgb(56, 198, 224);       // #38C6E0
    public static readonly Color CianoHover = Color.FromArgb(80, 212, 235);
    public static readonly Color TextoEscuro = Color.FromArgb(5, 19, 26);    // #05131A
    public static readonly Color Verde = Color.FromArgb(61, 220, 151);       // #3DDC97
    public static readonly Color Vermelho = Color.FromArgb(255, 107, 107);   // #FF6B6B
    public static readonly Color Amarelo = Color.FromArgb(245, 196, 81);     // #F5C451
}

internal sealed class OpcaoDisco
{
    public readonly string Pasta;
    public readonly string Rotulo;
    public readonly long LivreBytes;

    public OpcaoDisco(string pasta, string rotulo, long livreBytes)
    {
        Pasta = pasta;
        Rotulo = rotulo;
        LivreBytes = livreBytes;
    }

    public override string ToString()
    {
        return Rotulo;
    }
}

internal sealed class OpcaoQualidade
{
    public readonly string Valor;
    public readonly string Rotulo;

    public OpcaoQualidade(string valor, string rotulo)
    {
        Valor = valor;
        Rotulo = rotulo;
    }

    public override string ToString()
    {
        return Rotulo;
    }
}

internal sealed class Janela : Form
{
    private readonly string _modoInicial;
    public int CodigoSaida;

    // Area de execucao / status
    private readonly Panel _painelExecucao = new Panel();
    private readonly Label _status = new Label();
    private readonly Label _detalhe = new Label();
    private readonly ProgressBar _barra = new ProgressBar();
    private readonly Panel _cartaoLink = new Panel();
    private readonly TextBox _link = new TextBox();
    private readonly Label _rotuloLink = new Label();
    private readonly Label _dicaLink = new Label();
    private readonly TextBox _log = new TextBox();
    private readonly LinkLabel _verDetalhes = new LinkLabel();

    // Area do assistente (3 passos)
    private readonly Panel _painelWizard = new Panel();
    private readonly Label[] _indicadoresPasso = new Label[3];
    private readonly Panel _passo1 = new Panel();
    private readonly Panel _passo2 = new Panel();
    private readonly Panel _passo3 = new Panel();

    // Controles Passo 1 (Identidade e Privacidade)
    private readonly TextBox _txtNomeServidor = new TextBox();
    private readonly TextBox _txtAdminUsuario = new TextBox();
    private readonly Label _lblAdminPreview = new Label();
    private readonly RadioButton _rbPrivado = new RadioButton();
    private readonly RadioButton _rbAberto = new RadioButton();

    // Controles Passo 2 (Acesso, Qualidade e Disco)
    private readonly RadioButton _rbAcessoPublico = new RadioButton();
    private readonly RadioButton _rbAcessoDominio = new RadioButton();
    private readonly RadioButton _rbAcessoLocal = new RadioButton();
    private readonly Panel _painelDominio = new Panel();
    private readonly TextBox _txtDominio = new TextBox();
    private readonly TextBox _txtTunnelToken = new TextBox();
    private readonly ComboBox _cbQualidade = new ComboBox();
    private readonly Label _lblHardwareInfo = new Label();
    private readonly ComboBox _cbDisco = new ComboBox();

    // Controles Passo 3 (Pre-voo)
    private readonly Label _lblPreWin = new Label();
    private readonly Label _lblPreWsl = new Label();
    private readonly Label _lblPreDisco = new Label();
    private readonly Label _lblPreConflito = new Label();
    private readonly FlowLayoutPanel _acoesPreVoo = new FlowLayoutPanel();
    private readonly Label _lblResumoPreVoo = new Label();
    private bool _preVooRodando;
    private bool _preVooOkBase;
    private bool _preVooWslOk;
    private List<string> _conflitosDetectados = new List<string>();

    // Barra inferior de botoes
    private readonly FlowLayoutPanel _botoes = new FlowLayoutPanel();

    // Bandeja do sistema (NotifyIcon)
    private NotifyIcon _bandeja;
    private ContextMenuStrip _menuBandeja;
    private ToolStripMenuItem _menuStatus;
    private ToolStripMenuItem _menuAbrirPainel;
    private ToolStripMenuItem _menuCopiarLink;
    private ToolStripMenuItem _menuAbrirAxon;
    private ToolStripMenuItem _menuAtualizar;
    private ToolStripMenuItem _menuDesligar;
    private bool _servidorNoAr;
    private bool _saindoDeVerdade;
    private bool _emModoExecucao;

    // Estado da execucao
    private string _pasta;
    private string _pastaEscolhidaWizard;
    private Dictionary<string, string> _configWizard;
    private string _site;
    private string _painel;
    private string _linkErro;
    private string _erroCodigo;
    private string _erroTexto;
    private bool _desligarConflitos;
    private readonly StringBuilder _logCompleto = new StringBuilder();
    private Thread _trabalho;
    private volatile int _linhas;

    private static readonly Regex EtapaRegex = new Regex(@"^ETAPA=(\d+)/(\d+):(.*)$", RegexOptions.Compiled);

    public Janela(string modo)
    {
        _modoInicial = modo ?? "";
        Text = "Axon Servidor";
        try { Icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location); } catch { }
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96F, 96F);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Cores.Fundo;
        ForeColor = Cores.Texto;
        Font = new Font("Segoe UI", 9.5F);
        ClientSize = new Size(680, 540);

        MontaTela();
        MontaBandeja();
        Shown += delegate { InicializaFluxo(); };
        FormClosing += AoFechar;
        FormClosed += delegate { LimpaBandeja(); };
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) LimpaBandeja();
        base.Dispose(disposing);
    }

    // ---- montagem da UI ----------------------------------------------------
    private void MontaTela()
    {
        // Cabecalho Obsidian com borda inferior solida em ciano (2px)
        var topo = new Panel { Dock = DockStyle.Top, Height = 82, BackColor = Cores.Cartao };
        topo.Paint += delegate(object s, PaintEventArgs e)
        {
            using (var b = new SolidBrush(Cores.Ciano))
                e.Graphics.FillRectangle(b, 0, topo.Height - 2, topo.Width, 2);
        };
        var logo = new PictureBox { Location = new Point(22, 18), Size = new Size(44, 44), SizeMode = PictureBoxSizeMode.Zoom };
        try { logo.Image = new Icon(Icon, 64, 64).ToBitmap(); } catch { }
        var titulo = new Label
        {
            Text = "Axon Servidor",
            Font = new Font("Segoe UI Semibold", 16.5F),
            ForeColor = Cores.Texto,
            AutoSize = true,
            Location = new Point(78, 14),
            BackColor = Color.Transparent
        };
        var sub = new Label
        {
            Text = "Seu próprio servidor de chat, voz e vídeo. Você é o dono e o administrador.",
            ForeColor = Cores.Fraco,
            AutoSize = true,
            Location = new Point(80, 48),
            BackColor = Color.Transparent
        };
        topo.Controls.AddRange(new Control[] { logo, titulo, sub });

        // Barra inferior fixa de botoes
        var rodape = new Panel { Dock = DockStyle.Bottom, Height = 64, BackColor = Cores.Cartao };
        rodape.Paint += delegate(object s, PaintEventArgs e)
        {
            using (var p = new Pen(Cores.Borda))
                e.Graphics.DrawLine(p, 0, 0, rodape.Width, 0);
        };
        _botoes.FlowDirection = FlowDirection.RightToLeft;
        _botoes.Dock = DockStyle.Fill;
        _botoes.Padding = new Padding(16, 12, 16, 10);
        _botoes.WrapContents = false;
        rodape.Controls.Add(_botoes);

        // Painel de execucao / status / link
        _painelExecucao.Location = new Point(0, 82);
        _painelExecucao.Size = new Size(680, 394);
        _painelExecucao.BackColor = Cores.Fundo;
        MontaPainelExecucao();

        // Painel do assistente de 3 passos
        _painelWizard.Location = new Point(0, 82);
        _painelWizard.Size = new Size(680, 394);
        _painelWizard.BackColor = Cores.Fundo;
        _painelWizard.Visible = false;
        MontaPainelWizard();

        Controls.AddRange(new Control[] { _painelExecucao, _painelWizard, rodape, topo });
    }

    private void MontaPainelExecucao()
    {
        _status.SetBounds(24, 18, 632, 30);
        _status.Font = new Font("Segoe UI Semibold", 13.5F);
        _status.ForeColor = Cores.Texto;
        _status.Text = "Preparando…";

        _detalhe.SetBounds(24, 52, 632, 42);
        _detalhe.ForeColor = Cores.Fraco;

        _barra.SetBounds(24, 98, 632, 10);
        _barra.Style = ProgressBarStyle.Marquee;
        _barra.MarqueeAnimationSpeed = 25;

        _cartaoLink.SetBounds(24, 122, 632, 98);
        _cartaoLink.BackColor = Cores.Cartao;
        _cartaoLink.Visible = false;
        _cartaoLink.Paint += delegate(object s, PaintEventArgs e)
        {
            using (var p = new Pen(Cores.Borda))
                e.Graphics.DrawRectangle(p, 0, 0, _cartaoLink.Width - 1, _cartaoLink.Height - 1);
        };

        _rotuloLink.SetBounds(16, 12, 600, 18);
        _rotuloLink.Text = "LINK PARA OS AMIGOS";
        _rotuloLink.ForeColor = Cores.Ciano;
        _rotuloLink.Font = new Font("Segoe UI Semibold", 8.5F);

        _link.SetBounds(16, 36, 600, 28);
        _link.ReadOnly = true;
        _link.BorderStyle = BorderStyle.None;
        _link.BackColor = Cores.Cartao;
        _link.ForeColor = Cores.Texto;
        _link.Font = new Font("Consolas", 12.5F, FontStyle.Bold);

        _dicaLink.SetBounds(16, 68, 600, 20);
        _dicaLink.Text = "O painel admin sempre mostra o link atual e permite criar convites.";
        _dicaLink.ForeColor = Cores.Fraco;
        _dicaLink.Font = new Font("Segoe UI", 8.5F);

        _cartaoLink.Controls.AddRange(new Control[] { _rotuloLink, _link, _dicaLink });

        _verDetalhes.Text = "Mostrar detalhes";
        _verDetalhes.LinkColor = Cores.Ciano;
        _verDetalhes.ActiveLinkColor = Cores.CianoHover;
        _verDetalhes.AutoSize = true;
        _verDetalhes.Location = new Point(22, 232);
        _verDetalhes.LinkClicked += delegate { AlternaLog(); };

        _log.SetBounds(24, 256, 632, 126);
        _log.Multiline = true;
        _log.ReadOnly = true;
        _log.ScrollBars = ScrollBars.Vertical;
        _log.BackColor = Color.FromArgb(6, 9, 13);
        _log.ForeColor = Cores.Fraco;
        _log.BorderStyle = BorderStyle.FixedSingle;
        _log.Font = new Font("Consolas", 8.5F);
        _log.Visible = false;

        _painelExecucao.Controls.AddRange(new Control[]
        {
            _status, _detalhe, _barra, _cartaoLink, _verDetalhes, _log
        });
    }

    private void MontaPainelWizard()
    {
        // Barra de passos (1 Identidade | 2 Acesso e Disco | 3 Pre-voo)
        var barraPassos = new Panel { Location = new Point(24, 14), Size = new Size(632, 34), BackColor = Cores.Cartao };
        barraPassos.Paint += delegate(object s, PaintEventArgs e)
        {
            using (var p = new Pen(Cores.Borda))
                e.Graphics.DrawRectangle(p, 0, 0, barraPassos.Width - 1, barraPassos.Height - 1);
        };
        string[] nomes = { "1. Identidade", "2. Acesso e Disco", "3. Pré-voo" };
        for (int i = 0; i < 3; i++)
        {
            var lbl = new Label
            {
                Text = nomes[i],
                TextAlign = ContentAlignment.MiddleCenter,
                Font = new Font("Segoe UI Semibold", 9F),
                Location = new Point(i * 210 + 1, 1),
                Size = new Size(210, 32),
                BackColor = Cores.Cartao,
                ForeColor = Cores.Fraco
            };
            _indicadoresPasso[i] = lbl;
            barraPassos.Controls.Add(lbl);
        }

        // Container de cada passo
        foreach (var p in new[] { _passo1, _passo2, _passo3 })
        {
            p.Location = new Point(24, 58);
            p.Size = new Size(632, 326);
            p.BackColor = Cores.Fundo;
            p.Visible = false;
        }

        MontaPasso1();
        MontaPasso2();
        MontaPasso3();

        _painelWizard.Controls.AddRange(new Control[] { barraPassos, _passo1, _passo2, _passo3 });
    }

    private Panel CartaoSimples(int x, int y, int w, int h)
    {
        var p = new Panel { Location = new Point(x, y), Size = new Size(w, h), BackColor = Cores.Cartao };
        p.Paint += delegate(object s, PaintEventArgs e)
        {
            using (var pen = new Pen(Cores.Borda))
                e.Graphics.DrawRectangle(pen, 0, 0, p.Width - 1, p.Height - 1);
        };
        return p;
    }

    private TextBox EstilizaInput(TextBox tb, int x, int y, int w)
    {
        tb.SetBounds(x, y, w, 26);
        tb.BackColor = Cores.Superficie;
        tb.ForeColor = Cores.Texto;
        tb.BorderStyle = BorderStyle.FixedSingle;
        tb.Font = new Font("Segoe UI", 10F);
        return tb;
    }

    private void MontaPasso1()
    {
        var titulo = new Label
        {
            Text = "Identidade e privacidade do seu servidor",
            Font = new Font("Segoe UI Semibold", 12F),
            ForeColor = Cores.Texto,
            Location = new Point(0, 2),
            Size = new Size(632, 26)
        };

        var cardId = CartaoSimples(0, 34, 632, 134);
        var lblNome = new Label { Text = "Nome do servidor", ForeColor = Cores.Texto, Font = new Font("Segoe UI Semibold", 9F), Location = new Point(16, 14), AutoSize = true };
        EstilizaInput(_txtNomeServidor, 16, 36, 280);
        _txtNomeServidor.MaxLength = 32;
        _txtNomeServidor.Text = "Axon";

        var lblAdmin = new Label { Text = "Usuário administrador", ForeColor = Cores.Texto, Font = new Font("Segoe UI Semibold", 9F), Location = new Point(320, 14), AutoSize = true };
        EstilizaInput(_txtAdminUsuario, 320, 36, 294);
        _txtAdminUsuario.MaxLength = 24;
        _txtAdminUsuario.Text = "admin";
        _txtAdminUsuario.TextChanged += delegate
        {
            string limpo = Instalacao.SanitizaUsuario(_txtAdminUsuario.Text);
            _lblAdminPreview.Text = "Login do dono: @" + limpo + " (senha forte gerada automaticamente em ACESSOS.txt)";
        };

        _lblAdminPreview.Location = new Point(16, 74);
        _lblAdminPreview.Size = new Size(600, 44);
        _lblAdminPreview.ForeColor = Cores.Fraco;
        _lblAdminPreview.Font = new Font("Segoe UI", 8.5F);
        _lblAdminPreview.Text = "Login do dono: @admin (senha forte gerada automaticamente em ACESSOS.txt)";

        cardId.Controls.AddRange(new Control[] { lblNome, _txtNomeServidor, lblAdmin, _txtAdminUsuario, _lblAdminPreview });

        var cardPriv = CartaoSimples(0, 180, 632, 134);
        var lblPriv = new Label { Text = "Privacidade do cadastro", ForeColor = Cores.Texto, Font = new Font("Segoe UI Semibold", 9.5F), Location = new Point(16, 12), AutoSize = true };

        _rbPrivado.Text = "Privado — só quem tiver link de convite (Recomendado)";
        _rbPrivado.ForeColor = Cores.Texto;
        _rbPrivado.Font = new Font("Segoe UI Semibold", 9.5F);
        _rbPrivado.Location = new Point(18, 40);
        _rbPrivado.Size = new Size(596, 24);
        _rbPrivado.Checked = true;

        var hintPriv = new Label
        {
            Text = "Criamos um primeiro link de convite pronto para você mandar aos amigos.",
            ForeColor = Cores.Fraco,
            Font = new Font("Segoe UI", 8.5F),
            Location = new Point(38, 64),
            AutoSize = true
        };

        _rbAberto.Text = "Aberto — qualquer pessoa com o link do servidor pode criar conta";
        _rbAberto.ForeColor = Cores.Texto;
        _rbAberto.Location = new Point(18, 92);
        _rbAberto.Size = new Size(596, 24);

        cardPriv.Controls.AddRange(new Control[] { lblPriv, _rbPrivado, hintPriv, _rbAberto });

        _passo1.Controls.AddRange(new Control[] { titulo, cardId, cardPriv });
    }

    private void MontaPasso2()
    {
        var titulo = new Label
        {
            Text = "Acesso, qualidade de transmissão e pasta de instalação",
            Font = new Font("Segoe UI Semibold", 12F),
            ForeColor = Cores.Texto,
            Location = new Point(0, 2),
            Size = new Size(632, 26)
        };

        // Card Acesso
        var cardAcesso = CartaoSimples(0, 32, 632, 146);
        var lblAcesso = new Label { Text = "Modo de acesso", ForeColor = Cores.Texto, Font = new Font("Segoe UI Semibold", 9F), Location = new Point(16, 10), AutoSize = true };

        _rbAcessoPublico.Text = "Link público automático (Cloudflare — grátis, sem abrir portas)";
        _rbAcessoPublico.ForeColor = Cores.Texto;
        _rbAcessoPublico.Location = new Point(16, 34);
        _rbAcessoPublico.Size = new Size(600, 22);
        _rbAcessoPublico.Checked = true;

        _rbAcessoDominio.Text = "Domínio fixo (Cloudflare Tunnel — endereço próprio que não muda)";
        _rbAcessoDominio.ForeColor = Cores.Texto;
        _rbAcessoDominio.Location = new Point(16, 58);
        _rbAcessoDominio.Size = new Size(600, 22);

        _rbAcessoLocal.Text = "Apenas neste computador (offline / teste local)";
        _rbAcessoLocal.ForeColor = Cores.Texto;
        _rbAcessoLocal.Location = new Point(16, 82);
        _rbAcessoLocal.Size = new Size(600, 22);

        _painelDominio.Location = new Point(16, 108);
        _painelDominio.Size = new Size(600, 32);
        _painelDominio.BackColor = Cores.Cartao;
        _painelDominio.Visible = false;

        var lblDom = new Label { Text = "Domínio:", ForeColor = Cores.Fraco, Location = new Point(0, 5), AutoSize = true };
        EstilizaInput(_txtDominio, 62, 2, 210);
        var lblTok = new Label { Text = "Token Tunnel:", ForeColor = Cores.Fraco, Location = new Point(282, 5), AutoSize = true };
        EstilizaInput(_txtTunnelToken, 372, 2, 226);
        _txtTunnelToken.UseSystemPasswordChar = true;
        _painelDominio.Controls.AddRange(new Control[] { lblDom, _txtDominio, lblTok, _txtTunnelToken });

        EventHandler atualizaModoAcesso = delegate
        {
            _painelDominio.Visible = _rbAcessoDominio.Checked;
        };
        _rbAcessoPublico.CheckedChanged += atualizaModoAcesso;
        _rbAcessoDominio.CheckedChanged += atualizaModoAcesso;
        _rbAcessoLocal.CheckedChanged += atualizaModoAcesso;

        cardAcesso.Controls.AddRange(new Control[] { lblAcesso, _rbAcessoPublico, _rbAcessoDominio, _rbAcessoLocal, _painelDominio });

        // Card Hardware/Qualidade + Disco
        var cardHw = CartaoSimples(0, 188, 632, 134);
        var lblQual = new Label { Text = "Qualidade de vídeo e transmissão", ForeColor = Cores.Texto, Font = new Font("Segoe UI Semibold", 9F), Location = new Point(16, 10), AutoSize = true };

        _cbQualidade.Location = new Point(16, 32);
        _cbQualidade.Size = new Size(288, 28);
        _cbQualidade.DropDownStyle = ComboBoxStyle.DropDownList;
        _cbQualidade.BackColor = Cores.Superficie;
        _cbQualidade.ForeColor = Cores.Texto;
        _cbQualidade.FlatStyle = FlatStyle.Flat;
        _cbQualidade.Items.Add(new OpcaoQualidade("baixa", "Leve · 720p · 4 Mbit/s"));
        _cbQualidade.Items.Add(new OpcaoQualidade("media", "Equilibrado · 1080p · 8 Mbit/s"));
        _cbQualidade.Items.Add(new OpcaoQualidade("alta", "Máxima · 1440p · 14 Mbit/s"));

        string rec = HardwarePc.QualidadeRecomendada();
        int idxRec = rec == "alta" ? 2 : (rec == "baixa" ? 0 : 1);
        _cbQualidade.SelectedIndex = idxRec;

        _lblHardwareInfo.Location = new Point(16, 64);
        _lblHardwareInfo.Size = new Size(600, 20);
        _lblHardwareInfo.ForeColor = Cores.Ciano;
        _lblHardwareInfo.Font = new Font("Segoe UI", 8.5F);
        _lblHardwareInfo.Text = "Hardware detectado: " + HardwarePc.RamTotalGb() + " GB RAM · " +
            HardwarePc.NucleosCpu() + " núcleos — recomendado: " + HardwarePc.RotuloQualidade(rec);

        var lblDisco = new Label { Text = "Disco / pasta de instalação (mínimo 15 GB livres)", ForeColor = Cores.Texto, Font = new Font("Segoe UI Semibold", 9F), Location = new Point(320, 10), AutoSize = true };
        _cbDisco.Location = new Point(320, 32);
        _cbDisco.Size = new Size(294, 28);
        _cbDisco.DropDownStyle = ComboBoxStyle.DropDownList;
        _cbDisco.BackColor = Cores.Superficie;
        _cbDisco.ForeColor = Cores.Texto;
        _cbDisco.FlatStyle = FlatStyle.Flat;

        var hintDisco = new Label
        {
            Text = "Você pode alterar nome, privacidade, domínio e qualidade depois no Painel Admin.",
            ForeColor = Cores.Fraco,
            Font = new Font("Segoe UI", 8.5F),
            Location = new Point(16, 98),
            Size = new Size(600, 22)
        };

        cardHw.Controls.AddRange(new Control[] { lblQual, _cbQualidade, lblDisco, _cbDisco, _lblHardwareInfo, hintDisco });

        _passo2.Controls.AddRange(new Control[] { titulo, cardAcesso, cardHw });
    }

    private void MontaPasso3()
    {
        var titulo = new Label
        {
            Text = "Verificação automática de pré-voo",
            Font = new Font("Segoe UI Semibold", 12F),
            ForeColor = Cores.Texto,
            Location = new Point(0, 2),
            Size = new Size(632, 26)
        };

        var card = CartaoSimples(0, 34, 632, 184);
        Label[] linhas = { _lblPreWin, _lblPreWsl, _lblPreDisco, _lblPreConflito };
        for (int i = 0; i < linhas.Length; i++)
        {
            linhas[i].Location = new Point(18, 16 + i * 40);
            linhas[i].Size = new Size(596, 32);
            linhas[i].Font = new Font("Segoe UI", 9.5F);
            linhas[i].ForeColor = Cores.Fraco;
            linhas[i].Text = "Verificando…";
            card.Controls.Add(linhas[i]);
        }

        _acoesPreVoo.Location = new Point(0, 228);
        _acoesPreVoo.Size = new Size(632, 42);
        _acoesPreVoo.FlowDirection = FlowDirection.LeftToRight;
        _acoesPreVoo.WrapContents = false;

        _lblResumoPreVoo.Location = new Point(0, 276);
        _lblResumoPreVoo.Size = new Size(632, 46);
        _lblResumoPreVoo.ForeColor = Cores.Fraco;
        _lblResumoPreVoo.Font = new Font("Segoe UI", 8.5F);

        _passo3.Controls.AddRange(new Control[] { titulo, card, _acoesPreVoo, _lblResumoPreVoo });
    }

    private void MontaBandeja()
    {
        _menuBandeja = new ContextMenuStrip();
        _menuStatus = new ToolStripMenuItem("Axon Servidor") { Enabled = false };
        _menuAbrirPainel = new ToolStripMenuItem("Abrir Painel Admin", null, delegate { AbrePainel(); });
        _menuCopiarLink = new ToolStripMenuItem("Copiar link", null, delegate { CopiaLinkAtual(true); });
        _menuAbrirAxon = new ToolStripMenuItem("Abrir o Axon", null, delegate { if (_site != null) Instalacao.AbreNavegador(_site); });
        _menuAtualizar = new ToolStripMenuItem("Atualizar servidor", null, delegate { RestauraEExecuta("--atualizar"); });
        _menuDesligar = new ToolStripMenuItem("Desligar servidor", null, delegate { RestauraEExecuta("--desligar"); });
        var menuMostrar = new ToolStripMenuItem("Mostrar janela", null, delegate { RestauraJanela(); });
        var menuSair = new ToolStripMenuItem("Sair do ícone (servidor continua no ar)", null, delegate
        {
            _saindoDeVerdade = true;
            LimpaBandeja();
            Close();
        });

        _menuBandeja.Items.AddRange(new ToolStripItem[]
        {
            _menuStatus,
            new ToolStripSeparator(),
            _menuAbrirPainel,
            _menuCopiarLink,
            _menuAbrirAxon,
            new ToolStripSeparator(),
            _menuAtualizar,
            _menuDesligar,
            new ToolStripSeparator(),
            menuMostrar,
            menuSair
        });

        _bandeja = new NotifyIcon
        {
            Text = "Axon Servidor",
            ContextMenuStrip = _menuBandeja,
            Visible = false
        };
        try { _bandeja.Icon = Icon ?? SystemIcons.Application; } catch { }
        _bandeja.DoubleClick += delegate { RestauraJanela(); };
        AtualizaEstadoBandeja();
    }

    private void AtualizaEstadoBandeja()
    {
        if (_bandeja == null) return;
        UI(delegate
        {
            if (_bandeja == null) return;
            _menuStatus.Text = _servidorNoAr
                ? ("● No ar: " + (_site ?? "localhost"))
                : "○ Servidor parado";
            _menuAbrirPainel.Enabled = _servidorNoAr || _painel != null || _pasta != null;
            _menuCopiarLink.Enabled = !string.IsNullOrEmpty(_site);
            _menuAbrirAxon.Enabled = !string.IsNullOrEmpty(_site);
            _menuAtualizar.Enabled = !TrabalhoAtivo();
            _menuDesligar.Enabled = !TrabalhoAtivo();
            string tip = _servidorNoAr ? ("Axon Servidor — no ar") : "Axon Servidor";
            _bandeja.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;
        });
    }

    private void LimpaBandeja()
    {
        if (_bandeja != null)
        {
            try { _bandeja.Visible = false; } catch { }
            try { _bandeja.Dispose(); } catch { }
            _bandeja = null;
        }
        if (_menuBandeja != null)
        {
            try { _menuBandeja.Dispose(); } catch { }
            _menuBandeja = null;
        }
    }

    private void MinimizaParaBandeja()
    {
        if (_bandeja == null) return;
        _bandeja.Visible = true;
        AtualizaEstadoBandeja();
        Hide();
        try
        {
            _bandeja.ShowBalloonTip(2500, "Axon Servidor",
                "Seu servidor continua no ar em segundo plano. Clique duas vezes aqui para abrir.",
                ToolTipIcon.Info);
        }
        catch { }
    }

    private void RestauraJanela()
    {
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    private void RestauraEExecuta(string acao)
    {
        RestauraJanela();
        if (TrabalhoAtivo()) return;
        MostraModoExecucao();
        IniciaTarefa(acao);
    }

    private bool TrabalhoAtivo()
    {
        return _trabalho != null && _trabalho.IsAlive;
    }

    private void AlternaLog()
    {
        _log.Visible = !_log.Visible;
        _verDetalhes.Text = _log.Visible ? "Esconder detalhes" : "Mostrar detalhes";
        if (_log.Visible) { _log.SelectionStart = _log.TextLength; _log.ScrollToCaret(); }
    }

    private Button Botao(string texto, bool principal, EventHandler acao)
    {
        return BotaoEstilo(texto, principal ? "primario" : "secundario", acao);
    }

    private Button BotaoEstilo(string texto, string estilo, EventHandler acao)
    {
        bool prim = estilo == "primario";
        bool perigo = estilo == "perigo";
        var b = new Button
        {
            Text = texto,
            AutoSize = true,
            AutoSizeMode = AutoSizeMode.GrowAndShrink,
            Padding = new Padding(12, 5, 12, 5),
            FlatStyle = FlatStyle.Flat,
            BackColor = prim ? Cores.Ciano : Cores.Superficie,
            ForeColor = prim ? Cores.TextoEscuro : (perigo ? Cores.Vermelho : Cores.Texto),
            Font = new Font("Segoe UI Semibold", 9F),
            Cursor = Cursors.Hand,
            Margin = new Padding(8, 4, 0, 0)
        };
        b.FlatAppearance.BorderColor = prim ? Cores.Ciano : (perigo ? Cores.Vermelho : Cores.Borda);
        b.FlatAppearance.MouseOverBackColor = prim ? Cores.CianoHover : Color.FromArgb(30, 40, 56);
        b.Click += acao;
        return b;
    }

    private void Botoes(params Button[] lista)
    {
        _botoes.Controls.Clear();
        foreach (var b in lista) _botoes.Controls.Add(b);
    }

    private void UI(Action a)
    {
        if (IsDisposed) return;
        if (InvokeRequired) { try { BeginInvoke(a); } catch (ObjectDisposedException) { } catch (InvalidOperationException) { } }
        else a();
    }

    private void Status(string texto, string detalhe)
    {
        UI(delegate
        {
            if (texto != null) _status.Text = texto;
            if (detalhe != null) _detalhe.Text = detalhe;
        });
    }

    private void Log(string linha)
    {
        lock (_logCompleto) _logCompleto.AppendLine(linha);
        UI(delegate
        {
            _log.AppendText(linha + Environment.NewLine);
        });
    }

    private void Progresso(int pct)
    {
        UI(delegate
        {
            if (pct < 0) { _barra.Style = ProgressBarStyle.Marquee; return; }
            _barra.Style = ProgressBarStyle.Continuous;
            _barra.Value = Math.Max(0, Math.Min(100, pct));
        });
    }

    private void AoFechar(object sender, FormClosingEventArgs e)
    {
        if (!_saindoDeVerdade && TrabalhoAtivo() && e.CloseReason == CloseReason.UserClosing)
        {
            var r = MessageBox.Show(this,
                "O Axon ainda está em operação. Se fechar agora, ele continua em segundo plano, " +
                "mas você não verá o link nem os erros.\n\nFechar mesmo assim?",
                "Axon Servidor", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
            if (r != DialogResult.Yes) { e.Cancel = true; return; }
        }
        LimpaBandeja();
    }

    // ---- inicializacao / roteamento ----------------------------------------
    private void InicializaFluxo()
    {
        if (_modoInicial == "--desligar" || _modoInicial == "--atualizar")
        {
            MostraModoExecucao();
            IniciaTarefa(_modoInicial);
            return;
        }

        string origem = Instalacao.PastaDoExe();
        string existente = Instalacao.PastaInstalada();
        if (existente == null && File.Exists(Path.Combine(origem, ".instalado")))
            existente = origem;

        // 1. Deteccao instantanea de servidor ja no ar (sem re-executar Axon.ps1)
        if (_modoInicial == "" && existente != null)
        {
            string urlPainel = Instalacao.UrlDoPainel(existente);
            if (urlPainel != null && Instalacao.PortaAberta(Instalacao.PortaDaUrl(urlPainel, 8095)))
            {
                _pasta = existente;
                _painel = urlPainel;
                _site = Instalacao.LinkDoServidor(existente) ?? "http://localhost:8090";
                _servidorNoAr = true;
                MostraModoExecucao();
                MostraServidorJaNoAr();
                return;
            }
        }

        // 2. Primeira instalacao (ainda nao instalado) -> Assistente de 3 passos
        if (_modoInicial == "" && existente == null)
        {
            if (!ValidaAmbienteEPacoteSincrono(origem)) return;
            PopulaDiscosWizard();
            MostraModoWizard(0);
            return;
        }

        // 3. Ja instalado mas desligado (ou --painel quando desligado) -> liga direto
        MostraModoExecucao();
        IniciaTarefa("");
    }

    private bool ValidaAmbienteEPacoteSincrono(string origem)
    {
        Version windows = VersaoWindows.Real();
        if (!Environment.Is64BitOperatingSystem)
        {
            MostraModoExecucao();
            MostraErro("GERAL", "o Axon Servidor precisa de Windows 10 ou 11 de 64 bits.");
            return false;
        }
        if (windows.Major < 10 || windows.Build < 19041)
        {
            MostraModoExecucao();
            MostraErro("WINDOWS_ANTIGO", "este Windows é antigo demais (build " + windows.Build +
                ").\nAtualize pelo Windows Update para o Windows 10 21H2 ou mais novo, ou Windows 11.");
            return false;
        }
        string falta = Instalacao.ArquivoFaltando(origem);
        if (falta != null)
        {
            MostraModoExecucao();
            if (Instalacao.DentroDoTemp(origem))
                MostraErro("DENTRO_DO_ZIP", "o Axon foi aberto de dentro do .zip.\n" +
                    "Clique com o botão direito no Axon-Servidor.zip > \"Extrair tudo…\" e abra o " +
                    "\"Axon Servidor.exe\" da pasta extraída.");
            else
                MostraErro("PACOTE_INCOMPLETO", "falta \"" + falta + "\" no pacote. O download veio incompleto: " +
                    "baixe o Axon-Servidor.zip de novo e extraia tudo.");
            return false;
        }
        return true;
    }

    private void MostraModoExecucao()
    {
        _emModoExecucao = true;
        _painelWizard.Visible = false;
        _painelExecucao.Visible = true;
        _status.ForeColor = Cores.Texto;
        _detalhe.Height = 42;
        _barra.Top = 98;
    }

    // ---- assistente de 3 passos --------------------------------------------
    private void PopulaDiscosWizard()
    {
        _cbDisco.Items.Clear();
        List<OpcaoDisco> opcoes = Instalacao.DiscosElegiveis();
        foreach (var op in opcoes) _cbDisco.Items.Add(op);
        if (_cbDisco.Items.Count > 0) _cbDisco.SelectedIndex = 0;
    }

    private void MostraModoWizard(int passo)
    {
        _emModoExecucao = false;
        _painelExecucao.Visible = false;
        _painelWizard.Visible = true;
        _passo1.Visible = (passo == 0);
        _passo2.Visible = (passo == 1);
        _passo3.Visible = (passo == 2);

        for (int i = 0; i < 3; i++)
        {
            bool ativo = (i == passo);
            bool feito = (i < passo);
            _indicadoresPasso[i].BackColor = ativo ? Cores.Superficie : Cores.Cartao;
            _indicadoresPasso[i].ForeColor = ativo ? Cores.Ciano : (feito ? Cores.Verde : Cores.Fraco);
        }

        if (passo == 0)
        {
            Botoes(
                Botao("Próximo →", true, delegate { AvancaPasso1(); }),
                Botao("Cancelar", false, delegate { Close(); }));
        }
        else if (passo == 1)
        {
            Botoes(
                Botao("Próximo →", true, delegate { AvancaPasso2(); }),
                Botao("← Voltar", false, delegate { MostraModoWizard(0); }));
        }
        else
        {
            AtualizaBotoesPasso3();
            ExecutaPreVooAsync();
        }
    }

    private void AvancaPasso1()
    {
        string nome = _txtNomeServidor.Text.Trim();
        if (nome.Length == 0) _txtNomeServidor.Text = "Axon";
        _txtAdminUsuario.Text = Instalacao.SanitizaUsuario(_txtAdminUsuario.Text);
        MostraModoWizard(1);
    }

    private void AvancaPasso2()
    {
        if (_rbAcessoDominio.Checked)
        {
            string dom = _txtDominio.Text.Trim();
            string tok = _txtTunnelToken.Text.Trim();
            if (dom.Length < 3 || dom.IndexOf('.') < 0)
            {
                MessageBox.Show(this, "Informe um domínio válido (exemplo: chat.seudominio.com).",
                    "Domínio fixo", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                _txtDominio.Focus();
                return;
            }
            if (tok.Length < 10)
            {
                MessageBox.Show(this, "Informe o Token do Cloudflare Tunnel (gerado no painel Zero Trust).",
                    "Domínio fixo", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                _txtTunnelToken.Focus();
                return;
            }
        }
        MostraModoWizard(2);
    }

    private void AtualizaBotoesPasso3()
    {
        var btnCriar = Botao("Criar e ligar servidor", true, delegate { ConfirmaWizardELiga(); });
        btnCriar.Enabled = !_preVooRodando && _preVooOkBase && _preVooWslOk;
        var btnVoltar = Botao("← Voltar", false, delegate { MostraModoWizard(1); });
        btnVoltar.Enabled = !_preVooRodando;
        Botoes(btnCriar, btnVoltar);
    }

    private void ExecutaPreVooAsync()
    {
        if (_preVooRodando) return;
        _preVooRodando = true;
        _preVooOkBase = false;
        _preVooWslOk = false;
        _conflitosDetectados = new List<string>();
        _acoesPreVoo.Controls.Clear();
        _lblPreWin.ForeColor = Cores.Fraco; _lblPreWin.Text = "… Verificando versão do Windows…";
        _lblPreWsl.ForeColor = Cores.Fraco; _lblPreWsl.Text = "… Verificando WSL2…";
        _lblPreDisco.ForeColor = Cores.Fraco; _lblPreDisco.Text = "… Verificando espaço em disco…";
        _lblPreConflito.ForeColor = Cores.Fraco; _lblPreConflito.Text = "… Verificando outros Dockers / distros WSL…";
        _lblResumoPreVoo.Text = "Analisando este computador (~2 segundos)…";
        AtualizaBotoesPasso3();

        OpcaoDisco discoSelecionado = _cbDisco.SelectedItem as OpcaoDisco;
        string pastaAlvo = discoSelecionado != null ? discoSelecionado.Pasta : null;

        var th = new Thread(delegate()
        {
            Version win = VersaoWindows.Real();
            bool winOk = Environment.Is64BitOperatingSystem && win.Major >= 10 && win.Build >= 19041;

            bool wslOk = Instalacao.WslDisponivel();

            long livreBytes = 0;
            string driveLabel = "disco selecionado";
            if (!string.IsNullOrEmpty(pastaAlvo))
            {
                try
                {
                    var di = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(pastaAlvo)));
                    livreBytes = di.AvailableFreeSpace;
                    driveLabel = di.Name;
                }
                catch { }
            }
            bool discoOk = !string.IsNullOrEmpty(pastaAlvo) && livreBytes >= Instalacao.EspacoMinimoBytes;
            int livreGb = (int)(livreBytes / (1024L * 1024L * 1024L));

            List<string> conflitos = wslOk ? Instalacao.DistrosWslConflitantes() : new List<string>();

            UI(delegate
            {
                _preVooRodando = false;
                _preVooOkBase = winOk && discoOk;
                _preVooWslOk = wslOk;
                _conflitosDetectados = conflitos;

                _lblPreWin.ForeColor = winOk ? Cores.Verde : Cores.Vermelho;
                _lblPreWin.Text = (winOk ? "✓ " : "✕ ") + "Windows " + win.Major + " (build " + win.Build + ", 64 bits)";

                _lblPreWsl.ForeColor = wslOk ? Cores.Verde : Cores.Vermelho;
                _lblPreWsl.Text = wslOk
                    ? "✓ WSL2 instalado e pronto"
                    : "✕ WSL2 não encontrado — clique em \"Instalar WSL\" abaixo e reinicie o PC";

                _lblPreDisco.ForeColor = discoOk ? Cores.Verde : Cores.Vermelho;
                _lblPreDisco.Text = discoOk
                    ? ("✓ Espaço livre em " + driveLabel + ": " + livreGb + " GB (mínimo 15 GB)")
                    : ("✕ Espaço insuficiente em " + driveLabel + " (" + livreGb + " GB livres — precisa de 15 GB)");

                if (!wslOk)
                {
                    _lblPreConflito.ForeColor = Cores.Fraco;
                    _lblPreConflito.Text = "• Conflitos de Docker: será verificado após instalar o WSL";
                }
                else if (conflitos.Count == 0)
                {
                    _lblPreConflito.ForeColor = Cores.Verde;
                    _lblPreConflito.Text = "✓ Nenhum outro Docker/WSL conflitante rodando";
                }
                else
                {
                    _lblPreConflito.ForeColor = Cores.Amarelo;
                    _lblPreConflito.Text = "⚠ Em execução: " + string.Join(", ", conflitos.ToArray()) +
                        " (pode competir com as portas/memória do Axon)";
                }

                _acoesPreVoo.Controls.Clear();
                if (!wslOk)
                    _acoesPreVoo.Controls.Add(Botao("Instalar WSL", true, delegate { InstalaWsl(); }));
                if (conflitos.Count > 0)
                    _acoesPreVoo.Controls.Add(Botao("Desligar outro Docker", false, delegate { DesligaOutrosDockersPreVoo(); }));
                _acoesPreVoo.Controls.Add(Botao("Reverificar", false, delegate { ExecutaPreVooAsync(); }));

                if (_preVooOkBase && _preVooWslOk)
                {
                    _lblResumoPreVoo.ForeColor = Cores.Fraco;
                    _lblResumoPreVoo.Text = "Tudo pronto! Ao clicar em \"Criar e ligar servidor\", instalaremos em " +
                        (pastaAlvo ?? "pasta padrão") + " e abriremos o Painel Admin automaticamente.";
                }
                else
                {
                    _lblResumoPreVoo.ForeColor = Cores.Amarelo;
                    _lblResumoPreVoo.Text = "Resolva os itens marcados com ✕ acima e clique em \"Reverificar\" para continuar.";
                }

                AtualizaBotoesPasso3();
            });
        });
        th.IsBackground = true;
        th.Start();
    }

    private void DesligaOutrosDockersPreVoo()
    {
        _desligarConflitos = true;
        List<string> alvo = new List<string>(_conflitosDetectados);
        _lblResumoPreVoo.Text = "Desligando distros conflitantes…";
        var th = new Thread(delegate()
        {
            foreach (string d in alvo)
            {
                if (!Instalacao.NomeDistroValido(d)) continue;
                Instalacao.RodaWslSilencioso("--terminate \"" + d + "\"", 6000);
            }
            UI(delegate { ExecutaPreVooAsync(); });
        });
        th.IsBackground = true;
        th.Start();
    }

    private void ConfirmaWizardELiga()
    {
        OpcaoDisco disco = _cbDisco.SelectedItem as OpcaoDisco;
        OpcaoQualidade qual = _cbQualidade.SelectedItem as OpcaoQualidade;
        string nome = _txtNomeServidor.Text.Trim();
        if (nome.Length == 0) nome = "Axon";
        string admin = Instalacao.SanitizaUsuario(_txtAdminUsuario.Text);

        var cfg = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        cfg["NOME_SERVIDOR"] = nome;
        cfg["ADMIN_USUARIO"] = admin;
        cfg["CADASTRO_ABERTO"] = _rbAberto.Checked ? "sim" : "nao";
        string qualVal = qual != null ? qual.Valor : "media";
        if (qualVal == "baixa")
        {
            cfg["STREAM_MAX_RES"] = "720";
            cfg["STREAM_MAX_KBPS"] = "4000";
        }
        else if (qualVal == "alta")
        {
            cfg["STREAM_MAX_RES"] = "1440";
            cfg["STREAM_MAX_KBPS"] = "14000";
        }
        else
        {
            cfg["STREAM_MAX_RES"] = "1080";
            cfg["STREAM_MAX_KBPS"] = "8000";
        }
        if (_rbAcessoLocal.Checked)
        {
            cfg["LINK_PUBLICO"] = "nao";
            cfg["DOMINIO"] = "";
            cfg["CLOUDFLARE_TUNNEL_TOKEN"] = "";
        }
        else if (_rbAcessoDominio.Checked)
        {
            cfg["LINK_PUBLICO"] = "sim";
            cfg["DOMINIO"] = _txtDominio.Text.Trim();
            cfg["CLOUDFLARE_TUNNEL_TOKEN"] = _txtTunnelToken.Text.Trim();
        }
        else
        {
            cfg["LINK_PUBLICO"] = "sim";
            cfg["DOMINIO"] = "";
            cfg["CLOUDFLARE_TUNNEL_TOKEN"] = "";
        }

        _pastaEscolhidaWizard = disco != null ? disco.Pasta : null;
        _configWizard = cfg;
        MostraModoExecucao();
        IniciaTarefa("");
    }

    // ---- fluxo de execucao -------------------------------------------------
    private void MostraServidorJaNoAr()
    {
        bool publico = _site != null && _site.StartsWith("https://");
        string convite = Instalacao.LinkDeConvite(_pasta);
        _barra.Style = ProgressBarStyle.Continuous;
        _barra.Value = 100;
        _status.ForeColor = Cores.Verde;
        _status.Text = "Servidor já no ar!";
        _detalhe.Text = publico
            ? "Seu Axon Servidor está rodando em segundo plano. Use os atalhos abaixo ou minimize para a bandeja."
            : "Seu Axon Servidor está rodando localmente em segundo plano. O painel admin permite ativar o link público.";
        _link.Text = _site ?? "http://localhost:8090";
        _rotuloLink.Text = publico ? "LINK ATUAL PARA OS AMIGOS" : "ENDEREÇO LOCAL NESTE PC";
        _dicaLink.Text = !string.IsNullOrEmpty(convite)
            ? "Convite inicial salvo em ACESSOS.txt e disponível no Painel Admin."
            : "O painel admin sempre mostra o link atual e permite criar convites.";
        _cartaoLink.Visible = true;
        _verDetalhes.Visible = false;
        _log.Visible = false;
        if (_bandeja != null) _bandeja.Visible = true;
        AtualizaEstadoBandeja();

        Botoes(
            Botao("Abrir painel admin", true, delegate { AbrePainel(); }),
            Botao("Copiar link", false, delegate { CopiaLinkAtual(false); }),
            Botao("Abrir o Axon", false, delegate { if (_site != null) Instalacao.AbreNavegador(_site); }),
            Botao("Bandeja", false, delegate { MinimizaParaBandeja(); }),
            BotaoEstilo("Desligar", "perigo", delegate { RestauraEExecuta("--desligar"); }));
    }

    private void IniciaTarefa(string modo)
    {
        _verDetalhes.Visible = true;
        _cartaoLink.Visible = false;
        _status.ForeColor = Cores.Texto;
        Progresso(-1);
        Botoes(Botao("Fechar", false, delegate { Close(); }));
        AtualizaEstadoBandeja();

        _trabalho = new Thread(delegate()
        {
            try
            {
                if (modo == "--desligar") Desliga();
                else if (modo == "--atualizar") Atualiza();
                else Liga();
            }
            catch (Exception e)
            {
                Log(e.ToString());
                MostraErro("GERAL", e.Message);
            }
            finally
            {
                AtualizaEstadoBandeja();
            }
        });
        _trabalho.IsBackground = true;
        _trabalho.Start();
    }

    private void Atualiza()
    {
        _pasta = Instalacao.PastaInstalada() ?? Instalacao.PastaDoExe();
        Status("Atualizando o Axon Servidor…", "Fazendo backup do banco de dados, validando SHA-256 e instalando.");
        int codigo = RodaScript("-Atualizar");
        Instalacao.SalvaLog(_pasta, _logCompleto.ToString());
        if (codigo == 0)
        {
            _painel = Instalacao.UrlDoPainel(_pasta) ?? _painel;
            _site = Instalacao.LinkDoServidor(_pasta) ?? _site;
            _servidorNoAr = _painel != null && Instalacao.PortaAberta(Instalacao.PortaDaUrl(_painel, 8095));
            UI(delegate
            {
                _status.ForeColor = Cores.Verde;
                Status("Servidor atualizado!", "Seus dados foram preservados. Abra o painel admin para acompanhar.");
                _barra.Style = ProgressBarStyle.Continuous;
                _barra.Value = 100;
                Botoes(
                    Botao("Abrir painel admin", true, delegate { AbrePainel(); }),
                    Botao("Bandeja", false, delegate { MinimizaParaBandeja(); }),
                    Botao("Fechar", false, delegate { Close(); }));
            });
        }
        else
        {
            MostraErro(_erroCodigo ?? "UPDATE", _erroTexto ?? "a atualização não completou (rollback automático aplicado). Veja os detalhes.");
        }
    }

    private void Desliga()
    {
        _pasta = Instalacao.PastaInstalada() ?? Instalacao.PastaDoExe();
        Status("Desligando o servidor…", "Quem estiver conectado cai. Os dados ficam guardados.");
        int codigo = RodaScript("-Desligar");
        if (codigo == 0)
        {
            _servidorNoAr = false;
            UI(delegate
            {
                _status.ForeColor = Cores.Texto;
                Status("Servidor desligado", "Para ligar de novo, use o atalho \"Axon Servidor\".");
                _barra.Style = ProgressBarStyle.Continuous;
                _barra.Value = 100;
                if (_bandeja != null) _bandeja.Visible = false;
                Botoes(
                    Botao("Ligar novamente", false, delegate { RestauraEExecuta(""); }),
                    Botao("Fechar", true, delegate { Close(); }));
            });
        }
        else
        {
            MostraErro(_erroCodigo ?? "GERAL", _erroTexto ?? "não consegui desligar (veja os detalhes).");
        }
    }

    private void Liga()
    {
        string origem = Instalacao.PastaDoExe();
        Log("Axon Servidor " + Assembly.GetExecutingAssembly().GetName().Version + " em " + origem);
        Version windows = VersaoWindows.Real();
        Log("Windows " + windows + (Environment.Is64BitOperatingSystem ? " 64 bits" : " 32 bits"));

        if (!Environment.Is64BitOperatingSystem)
        {
            MostraErro("GERAL", "o Axon Servidor precisa de Windows 10 ou 11 de 64 bits.");
            return;
        }
        if (windows.Major < 10 || windows.Build < 19041)
        {
            MostraErro("WINDOWS_ANTIGO", "este Windows é antigo demais (versão " + windows.Build +
                ").\nAtualize pelo Windows Update para o Windows 10 21H2 ou mais novo, ou Windows 11.");
            return;
        }

        // 1. pacote completo?
        string falta = Instalacao.ArquivoFaltando(origem);
        if (falta != null)
        {
            if (Instalacao.DentroDoTemp(origem))
                MostraErro("DENTRO_DO_ZIP", "o Axon foi aberto de dentro do .zip.\n" +
                    "Clique com o botão direito no Axon-Servidor.zip > \"Extrair tudo…\" e abra o " +
                    "\"Axon Servidor.exe\" da pasta extraída.");
            else
                MostraErro("PACOTE_INCOMPLETO", "falta \"" + falta + "\" no pacote. O download veio incompleto: " +
                    "baixe o Axon-Servidor.zip de novo e extraia tudo.");
            return;
        }

        // 2. instala/atualiza na pasta fixa (ou pasta escolhida no assistente)
        _pasta = !string.IsNullOrEmpty(_pastaEscolhidaWizard)
            ? _pastaEscolhidaWizard
            : Instalacao.EscolhePasta(origem);
        Log("Pasta de instalação: " + _pasta);
        if (!Instalacao.Iguais(origem, _pasta))
        {
            Instalacao.GarantePastaSegura(_pasta, Log);
            Status("Instalando o Axon Servidor…", "Copiando para " + _pasta + " (só na primeira vez ou numa atualização).");
            Instalacao.Copia(origem, _pasta, delegate(int pct) { Progresso(pct); });
            Progresso(-1);
            Log("Pacote copiado.");
        }
        if (_configWizard != null)
        {
            Instalacao.AtualizaAxonConf(_pasta, _configWizard);
            Log("Preferências do assistente salvas em axon.conf.");
            _configWizard = null;
        }
        Instalacao.MarcaInstalado(_pasta);
        Instalacao.TiraMarcaDaInternet(_pasta);
        Instalacao.CriaAtalhos(_pasta, Log);

        // 3. liga
        Status("Ligando o servidor…", "Na primeira vez leva de 5 a 10 minutos. Pode deixar esta janela aberta.");
        string extra = _desligarConflitos ? " -DesligarConflitos" : "";
        int codigo = RodaScript(extra);
        Instalacao.SalvaLog(_pasta, _logCompleto.ToString());
        if (codigo != 0 || _site == null)
        {
            MostraErro(_erroCodigo ?? "START", _erroTexto ?? "o servidor não subiu. Veja os detalhes abaixo.");
            return;
        }
        _servidorNoAr = true;
        Pronto();
    }

    private int RodaScript(string argumentos)
    {
        _erroCodigo = null; _erroTexto = null;
        string script = Path.Combine(_pasta, "scripts", "Axon.ps1");
        string ps = Instalacao.BinarioSistema(@"WindowsPowerShell\v1.0\powershell.exe");
        if (!File.Exists(ps))
            throw new FileNotFoundException("Windows PowerShell não encontrado em System32.", ps);
        var info = new ProcessStartInfo(ps,
            "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\" -Gui " + argumentos.Trim());
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        info.StandardOutputEncoding = Encoding.UTF8;
        info.StandardErrorEncoding = Encoding.UTF8;
        info.WorkingDirectory = _pasta;
        using (var p = new Process())
        {
            p.StartInfo = info;
            p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) Linha(e.Data); };
            p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) Linha(e.Data); };
            p.Start();
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            while (!p.WaitForExit(500)) { }
            var fim = DateTime.UtcNow.AddSeconds(3);
            int antes = -1;
            while (DateTime.UtcNow < fim && _linhas != antes)
            {
                antes = _linhas;
                Thread.Sleep(400);
            }
            return p.ExitCode;
        }
    }

    private void Linha(string l)
    {
        _linhas++;
        string t = l.TrimEnd();
        if (t.StartsWith("PAINEL="))
        {
            string candPainel = t.Substring(7).Trim();
            if (Instalacao.UrlPainelValida(candPainel)) _painel = candPainel;
            return;
        }
        if (t.StartsWith("SITE="))
        {
            string candSite = t.Substring(5).Trim();
            if (Instalacao.UrlSiteValida(candSite)) { _site = candSite; Log("SITE=" + candSite); }
            return;
        }
        if (t.StartsWith("LINK_ERRO=")) { _linkErro = t.Substring(10); Log(t); return; }
        if (t.StartsWith("ERRO_CODIGO=")) { _erroCodigo = t.Substring(12); return; }
        if (t.StartsWith("ERRO=")) { _erroTexto = t.Substring(5); return; }

        Match mEtapa = EtapaRegex.Match(t.Trim());
        if (mEtapa.Success)
        {
            int atual, total;
            if (int.TryParse(mEtapa.Groups[1].Value, out atual) &&
                int.TryParse(mEtapa.Groups[2].Value, out total) && total > 0)
            {
                string rotulo = mEtapa.Groups[3].Value.Trim();
                int pct = atual >= total ? 95 : Math.Max(8, (int)((atual * 95L) / total));
                Progresso(pct);
                Status(rotulo + " (" + atual + "/" + total + ")", "");
                Log("[" + atual + "/" + total + "] " + rotulo);
                return;
            }
        }

        Log(t);
        string s = t.Trim();
        if (s.StartsWith("-> ")) Status(Amigavel(s.Substring(3)), "");
        else if (s.Length > 0 && !s.StartsWith("OK ") && t.StartsWith("   ") && !s.StartsWith("!!")) Status(null, s);
        else if (s.StartsWith("!!")) Status(null, s.Substring(2).Trim());
    }

    private static string Amigavel(string passo)
    {
        if (passo.StartsWith("Instalando")) return "Instalando o sistema do Axon…";
        if (passo.StartsWith("Ligando")) return "Ligando o servidor…";
        if (passo.StartsWith("Subindo")) return "Subindo o Axon…";
        if (passo.StartsWith("Atualizando")) return "Atualizando a configuração…";
        return passo + "…";
    }

    private void CopiaLinkAtual(bool mostrarBalao)
    {
        if (string.IsNullOrEmpty(_site)) return;
        try
        {
            Clipboard.SetText(_site);
            if (_emModoExecucao && _cartaoLink.Visible)
            {
                bool pub = _site.StartsWith("https://");
                _rotuloLink.Text = (pub ? "LINK PARA OS AMIGOS" : "ENDEREÇO NESTE PC") + "  ·  copiado!";
            }
            if (mostrarBalao && _bandeja != null && _bandeja.Visible)
                _bandeja.ShowBalloonTip(1800, "Axon Servidor", "Link copiado: " + _site, ToolTipIcon.Info);
        }
        catch { }
    }

    private void Pronto()
    {
        bool publico = _site.StartsWith("https://");
        string convite = Instalacao.LinkDeConvite(_pasta);
        UI(delegate
        {
            _barra.Style = ProgressBarStyle.Continuous;
            _barra.Value = 100;
            _status.ForeColor = Cores.Verde;
            Status("Servidor no ar!", publico
                ? "Mande o link abaixo para os amigos. O painel admin abriu no navegador."
                : _linkErro != null
                    ? "O Axon está no ar neste PC, mas o link público não saiu: " + _linkErro + " Ele liga sozinho quando a conexão com a Cloudflare voltar."
                    : "O Axon está funcionando só neste PC (link público desligado no painel).");
            _link.Text = _site;
            _rotuloLink.Text = publico ? "LINK PARA OS AMIGOS" : "ENDEREÇO NESTE PC";
            _dicaLink.Text = !string.IsNullOrEmpty(convite)
                ? "Primeiro link de convite pronto em ACESSOS.txt e no Painel Admin."
                : "O painel admin sempre mostra o link atual e permite criar convites.";
            _cartaoLink.Visible = true;
            if (publico) { try { Clipboard.SetText(_site); _rotuloLink.Text += "  ·  já copiado"; } catch { } }
            if (_bandeja != null) _bandeja.Visible = true;
            AtualizaEstadoBandeja();
            Botoes(
                Botao("Abrir painel admin", true, delegate { AbrePainel(); }),
                Botao("Copiar link", false, delegate { CopiaLinkAtual(false); }),
                Botao("Abrir o Axon", false, delegate { Instalacao.AbreNavegador(_site); }),
                Botao("Bandeja", false, delegate { MinimizaParaBandeja(); }),
                BotaoEstilo("Desligar", "perigo", delegate { RestauraEExecuta("--desligar"); }));
        });
        AbrePainel();
    }

    private void AbrePainel()
    {
        string url = _painel ?? (_pasta != null ? Instalacao.UrlDoPainel(_pasta) : null);
        if (url != null && Instalacao.UrlPainelValida(url)) Instalacao.AbreNavegador(url);
        else if (_pasta != null)
        {
            string acessos = Path.Combine(_pasta, "ACESSOS.txt");
            string notepad = Instalacao.BinarioSistema("notepad.exe");
            if (File.Exists(acessos) && File.Exists(notepad))
                Process.Start(new ProcessStartInfo(notepad, "\"" + acessos + "\"") { UseShellExecute = false });
            if (_site != null && Instalacao.UrlSiteValida(_site)) Instalacao.AbreNavegador(_site);
        }
    }

    private void MostraErro(string codigo, string texto)
    {
        if (_pasta != null) Instalacao.SalvaLog(_pasta, _logCompleto.ToString());
        UI(delegate
        {
            MostraModoExecucao();
            _barra.Style = ProgressBarStyle.Continuous;
            _barra.Value = 0;
            _status.ForeColor = Cores.Vermelho;
            _status.Text = "Não deu certo";
            string safe = string.IsNullOrEmpty(texto) ? "erro desconhecido" : texto;
            string t = char.ToUpper(safe[0]) + safe.Substring(1);
            _detalhe.Text = t.Length > 260 ? t.Substring(0, 257) + "…" : t;
            _detalhe.Height = 60;
            _barra.Top = 116;
            if (!_log.Visible) AlternaLog();
            var lista = new List<Button>();
            if (codigo == "SEM_WSL" || codigo == "SEM_VIRTUALIZACAO")
                lista.Add(Botao("Instalar WSL", true, delegate { InstalaWsl(); }));
            if (codigo != null && codigo.StartsWith("CONFLITO:"))
                lista.Add(Botao("Desligar o outro e continuar", true, delegate { _desligarConflitos = true; Recomeca(); }));
            if (codigo != "DENTRO_DO_ZIP" && codigo != "PACOTE_INCOMPLETO" && codigo != "WINDOWS_ANTIGO")
                lista.Add(Botao("Tentar de novo", lista.Count == 0, delegate { Recomeca(); }));
            lista.Add(Botao("Copiar diagnóstico", false, delegate { CopiaDiagnostico(safe); }));
            lista.Add(Botao("Fechar", false, delegate { Close(); }));
            Botoes(lista.ToArray());
            CodigoSaida = 1;
        });
    }

    private void Recomeca()
    {
        _status.ForeColor = Cores.Texto;
        _detalhe.Height = 42;
        _barra.Top = 98;
        _site = null; _painel = null; _linkErro = null;
        IniciaTarefa(_modoInicial == "--atualizar" || _modoInicial == "--desligar" ? _modoInicial : "");
    }

    private void CopiaDiagnostico(string erro)
    {
        string texto;
        lock (_logCompleto) texto = _logCompleto.ToString();
        string erroLimpo = Instalacao.RedigeSegredos(erro ?? "");
        string logLimpo = Instalacao.RedigeSegredos(texto);
        try
        {
            Clipboard.SetText("ERRO: " + erroLimpo + "\r\n\r\n" + logLimpo);
            MessageBox.Show(this, "Diagnóstico copiado. Cole numa mensagem para quem te mandou o Axon.",
                "Axon Servidor", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
        catch { }
    }

    private void InstalaWsl()
    {
        var r = MessageBox.Show(this,
            "Vou pedir permissão de administrador para instalar o WSL (o Linux do Windows, que o Axon usa).\n\n" +
            "Depois que terminar, REINICIE o computador e abra o Axon Servidor de novo.\n\n" +
            "Se o Windows avisar de virtualização desligada, ligue \"Intel VT-x\" ou \"AMD SVM\" na BIOS/UEFI.",
            "Instalar WSL", MessageBoxButtons.OKCancel, MessageBoxIcon.Information);
        if (r != DialogResult.OK) return;
        try
        {
            string sys32 = Environment.GetFolderPath(Environment.SpecialFolder.System);
            string cmd = Path.Combine(sys32, "cmd.exe");
            string wsl = Path.Combine(sys32, "wsl.exe");
            string dism = Path.Combine(sys32, "dism.exe");
            var info = new ProcessStartInfo(cmd,
                "/c \"\"" + wsl + "\" --install --no-distribution & \"" + dism + "\" /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart & " +
                "\"" + dism + "\" /online /enable-feature /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart & " +
                "\"" + wsl + "\" --update & echo. & echo Pronto. Reinicie o computador e abra o Axon Servidor de novo. & pause\"");
            info.WorkingDirectory = sys32;
            info.Verb = "runas";
            info.UseShellExecute = true;
            Process.Start(info);
        }
        catch (Exception e)
        {
            MessageBox.Show(this, "Não consegui pedir permissão de administrador: " + e.Message, "Instalar WSL",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }
}

internal static class Instalacao
{
    private const string NomePasta = "Axon Servidor";
    public const long EspacoMinimoBytes = 15L * 1024 * 1024 * 1024;
    private static readonly string[] Essenciais =
    {
        @"imagens\axon-distro.tar.gz", @"imagens\axon-imagens.tar.gz", @"scripts\Axon.ps1",
        @"scripts\servidor\axon-start.sh", "axon.conf"
    };
    // Nunca sobrescritos numa atualizacao: sao do dono.
    private static readonly string[] DoDono = { "axon.conf", "ACESSOS.txt", ".instalado", ".pacote-versao" };

    public static string PastaDoExe()
    {
        return Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
    }

    public static string ArquivoFaltando(string pasta)
    {
        foreach (var f in Essenciais)
            if (!File.Exists(Path.Combine(pasta, f))) return f;
        return null;
    }

    public static bool DentroDoTemp(string pasta)
    {
        string temp = Path.GetFullPath(Path.GetTempPath()).TrimEnd('\\');
        return pasta.StartsWith(temp, StringComparison.OrdinalIgnoreCase) ||
               pasta.IndexOf(@"\Temp\", StringComparison.OrdinalIgnoreCase) >= 0 ||
               pasta.IndexOf(".zip", StringComparison.OrdinalIgnoreCase) >= 0 && !Directory.Exists(Path.Combine(pasta, "imagens"));
    }

    public static bool Iguais(string a, string b)
    {
        return string.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
    }

    public static string SanitizaUsuario(string bruto)
    {
        string limpo = Regex.Replace((bruto ?? "").ToLowerInvariant(), @"[^a-z0-9_]", "");
        return limpo.Length > 0 ? limpo : "admin";
    }

    /// <summary>Lista discos fixos prontos, priorizando os com >= 15 GB livres.</summary>
    public static List<OpcaoDisco> DiscosElegiveis()
    {
        var lista = new List<OpcaoDisco>();
        string local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), NomePasta);
        string raizLocal = Path.GetPathRoot(local);
        var vistos = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var d in DriveInfo.GetDrives())
        {
            try
            {
                if (d.DriveType != DriveType.Fixed || !d.IsReady) continue;
                bool ehLocal = string.Equals(d.RootDirectory.FullName, raizLocal, StringComparison.OrdinalIgnoreCase);
                string pasta = ehLocal ? local : Path.Combine(d.RootDirectory.FullName, NomePasta);
                if (!vistos.Add(pasta)) continue;
                long livreGb = d.AvailableFreeSpace / (1024L * 1024L * 1024L);
                string rotulo = (ehLocal ? d.Name + " (Padrão · " : d.Name + " (") + livreGb + " GB livres)";
                lista.Add(new OpcaoDisco(pasta, rotulo, d.AvailableFreeSpace));
            }
            catch { }
        }

        // Mantem discos >= 15 GB primeiro (disco local primeiro se tiver >= 15 GB, senao o maior)
        var elegiveis = lista.Where(x => x.LivreBytes >= EspacoMinimoBytes)
            .OrderByDescending(x => string.Equals(x.Pasta, local, StringComparison.OrdinalIgnoreCase))
            .ThenByDescending(x => x.LivreBytes)
            .ToList();
        if (elegiveis.Count > 0) return elegiveis;
        return lista.OrderByDescending(x => x.LivreBytes).ToList();
    }

    public static string SanitizaValorConf(string bruto)
    {
        if (string.IsNullOrEmpty(bruto)) return "";
        return Regex.Replace(bruto, @"[\x00-\x1f\x7f\u0085\u2028\u2029""'`$;\\|&<>]", "").Trim();
    }

    public static bool NomeDistroValido(string nome)
    {
        return !string.IsNullOrEmpty(nome) &&
               Regex.IsMatch(nome, @"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$");
    }

    /// <summary>Atualiza chaves em axon.conf preservando todos os comentarios existentes.</summary>
    public static void AtualizaAxonConf(string pasta, IDictionary<string, string> valores)
    {
        string caminho = Path.Combine(pasta, "axon.conf");
        var utf8SemBom = new UTF8Encoding(false);
        string[] linhas = File.Exists(caminho)
            ? File.ReadAllText(caminho, Encoding.UTF8).Replace("\r\n", "\n").Split('\n')
            : new string[0];

        var aplicadas = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var saida = new List<string>(linhas.Length + valores.Count);
        var chaveRe = new Regex(@"^\s*([A-Z0-9_]+)\s*=", RegexOptions.Compiled);
        var chaveValidaRe = new Regex(@"^[A-Z0-9_]+$", RegexOptions.Compiled);

        foreach (string linha in linhas)
        {
            Match m = chaveRe.Match(linha);
            if (m.Success)
            {
                string chave = m.Groups[1].Value;
                string novoValor;
                if (valores.TryGetValue(chave, out novoValor))
                {
                    string seguro = SanitizaValorConf(novoValor);
                    saida.Add(chave + "=" + seguro);
                    aplicadas.Add(chave);
                    continue;
                }
            }
            saida.Add(linha);
        }

        foreach (var par in valores)
        {
            if (aplicadas.Contains(par.Key)) continue;
            if (!chaveValidaRe.IsMatch(par.Key)) continue;
            string seguro = SanitizaValorConf(par.Value);
            saida.Add(par.Key + "=" + seguro);
        }

        File.WriteAllText(caminho, string.Join("\r\n", saida.ToArray()).TrimEnd() + "\r\n", utf8SemBom);
    }

    public static bool WslDisponivel()
    {
        string saida;
        int code = RodaWslSilencioso("--status", 4000, out saida);
        if (code == 0) return true;
        int code2 = RodaWslSilencioso("-l -q", 4000, out saida);
        return code2 == 0;
    }

    public static List<string> DistrosWslConflitantes()
    {
        var lista = new List<string>();
        string saida;
        if (RodaWslSilencioso("-l -q --running", 4000, out saida) != 0) return lista;
        foreach (string bruto in saida.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
        {
            string nome = bruto.Replace("\0", "").Trim();
            if (!NomeDistroValido(nome)) continue;
            if (string.Equals(nome, "axon-portatil", StringComparison.OrdinalIgnoreCase)) continue;
            lista.Add(nome);
        }
        return lista;
    }

    public static int RodaWslSilencioso(string args, int timeoutMs)
    {
        string ignorar;
        return RodaWslSilencioso(args, timeoutMs, out ignorar);
    }

    public static string BinarioSistema(string relativo)
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), relativo);
    }

    public static bool UrlSiteValida(string url)
    {
        if (string.IsNullOrEmpty(url)) return false;
        if (!Regex.IsMatch(url, @"^https?://[^\s""<>]+$", RegexOptions.IgnoreCase)) return false;
        Uri u;
        return Uri.TryCreate(url, UriKind.Absolute, out u) &&
               (u.Scheme == Uri.UriSchemeHttp || u.Scheme == Uri.UriSchemeHttps);
    }

    public static bool UrlPainelValida(string url)
    {
        return !string.IsNullOrEmpty(url) &&
               Regex.IsMatch(url, @"^http://127\.0\.0\.1:\d+/#t=[A-Za-z0-9]+$");
    }

    public static string RedigeSegredos(string texto)
    {
        if (string.IsNullOrEmpty(texto)) return "";
        string r = Regex.Replace(texto, @"(?m)^PAINEL=.*$", "PAINEL=***");
        r = Regex.Replace(r, @"(#t=)[A-Za-z0-9._~+/=-]+", "$1***");
        r = Regex.Replace(r, @"(\bauthorization\s*[:=]\s*(?:bearer\s+)?|\bbearer\s+)[A-Za-z0-9._~+/=-]+", "$1***", RegexOptions.IgnoreCase);
        r = Regex.Replace(r, @"([?&](?:token|key|secret|password|senha)=)[^&\s]+", "$1***", RegexOptions.IgnoreCase);
        r = Regex.Replace(r, @"\b([A-Z0-9_]{0,32}?(?:senha|password|passwd|token|secret|api_key|apikey|jwt|cookie)[A-Z0-9_]{0,32})([""']?\s*[:=]\s*)(?:""[^""\r\n]*""|'[^'\r\n]*'|[^\s,;""'\]\r\n]+)", "$1$2***", RegexOptions.IgnoreCase);
        return r;
    }

    public static bool EhReparsePoint(string caminho)
    {
        try
        {
            if (string.IsNullOrEmpty(caminho)) return false;
            if (!File.Exists(caminho) && !Directory.Exists(caminho)) return false;
            FileAttributes attr = File.GetAttributes(caminho);
            return (attr & FileAttributes.ReparsePoint) != 0;
        }
        catch { return true; }
    }

    public static bool DonoEhUsuarioAtual(string caminho)
    {
        try
        {
            using (var id = WindowsIdentity.GetCurrent())
            {
                if (id == null || id.User == null) return false;
                DirectorySecurity sec = Directory.GetAccessControl(caminho);
                IdentityReference dono = sec.GetOwner(typeof(SecurityIdentifier));
                return dono != null && dono.Equals(id.User);
            }
        }
        catch { return false; }
    }

    public static void GarantePastaSegura(string pasta)
    {
        GarantePastaSegura(pasta, null);
    }

    public static void GarantePastaSegura(string pasta, Action<string> log)
    {
        string cheia = Path.GetFullPath(pasta);
        if (Directory.Exists(cheia))
        {
            if (EhReparsePoint(cheia))
                throw new IOException("a pasta de destino é um link simbólico/junção não confiável: " + cheia);
            string localRoot = Path.GetFullPath(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)).TrimEnd('\\') + @"\";
            if (!cheia.StartsWith(localRoot, StringComparison.OrdinalIgnoreCase) && !DonoEhUsuarioAtual(cheia))
                throw new IOException("a pasta de destino pertence a outro usuário: " + cheia);
            return;
        }
        Directory.CreateDirectory(cheia);
        string localBase = Path.GetFullPath(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)).TrimEnd('\\') + @"\";
        if (!cheia.StartsWith(localBase, StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                using (var id = WindowsIdentity.GetCurrent())
                {
                    if (id != null && id.User != null)
                    {
                        var ds = new DirectorySecurity();
                        ds.SetAccessRuleProtection(true, false);
                        var heranca = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
                        ds.AddAccessRule(new FileSystemAccessRule(id.User, FileSystemRights.FullControl, heranca, PropagationFlags.None, AccessControlType.Allow));
                        ds.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), FileSystemRights.FullControl, heranca, PropagationFlags.None, AccessControlType.Allow));
                        ds.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), FileSystemRights.FullControl, heranca, PropagationFlags.None, AccessControlType.Allow));
                        Directory.SetAccessControl(cheia, ds);
                    }
                }
            }
            catch (Exception e)
            {
                string aviso = "Aviso: não foi possível restringir permissões (ACL) da pasta \"" + cheia + "\": " + e.Message;
                if (log != null) log(aviso);
                else Trace.WriteLine(aviso);
            }
        }
    }

    private static string Sha256Arquivo(string caminho)
    {
        using (var sha = SHA256.Create())
        using (var fs = new FileStream(caminho, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            byte[] hash = sha.ComputeHash(fs);
            var sb = new StringBuilder(hash.Length * 2);
            foreach (byte b in hash) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }
    }

    public static int RodaWslSilencioso(string args, int timeoutMs, out string saida)
    {
        saida = "";
        try
        {
            string wsl = BinarioSistema("wsl.exe");
            if (!File.Exists(wsl)) return -1;
            var psi = new ProcessStartInfo(wsl, args)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            try { psi.EnvironmentVariables["WSL_UTF8"] = "1"; } catch { }
            var sbOut = new StringBuilder();
            var trava = new object();
            using (var outFim = new ManualResetEvent(false))
            using (var errFim = new ManualResetEvent(false))
            using (var p = new Process())
            {
                p.StartInfo = psi;
                p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data == null) { try { outFim.Set(); } catch { } return; }
                    lock (trava) sbOut.AppendLine(e.Data);
                };
                p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data == null) { try { errFim.Set(); } catch { } }
                };
                if (!p.Start()) return -1;
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                if (!p.WaitForExit(timeoutMs))
                {
                    try { p.Kill(); } catch { }
                    try { p.CancelOutputRead(); } catch { }
                    try { p.CancelErrorRead(); } catch { }
                    return -1;
                }
                outFim.WaitOne(500);
                errFim.WaitOne(200);
                lock (trava) saida = sbOut.ToString().Replace("\0", "");
                return p.ExitCode;
            }
        }
        catch
        {
            return -1;
        }
    }

    /// <summary>Pasta da instalacao existente: prioriza HKCU Lxss e %LOCALAPPDATA%, validando dono e ReparsePoint em raiz de disco.</summary>
    public static string PastaInstalada()
    {
        try
        {
            using (var lxss = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Lxss"))
            {
                if (lxss != null)
                    foreach (var nome in lxss.GetSubKeyNames())
                        using (var k = lxss.OpenSubKey(nome))
                        {
                            if (k == null || (k.GetValue("DistributionName") as string) != "axon-portatil") continue;
                            string disco = ((k.GetValue("BasePath") as string) ?? "").Replace(@"\\?\", "").TrimEnd('\\');
                            string pasta = Path.GetDirectoryName(disco);
                            if (pasta != null && !EhReparsePoint(pasta) && File.Exists(Path.Combine(pasta, @"scripts\Axon.ps1"))) return pasta;
                        }
            }
        }
        catch { }
        string local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), NomePasta);
        if (!EhReparsePoint(local) && File.Exists(Path.Combine(local, ".instalado"))) return local;
        foreach (var d in DriveInfo.GetDrives())
        {
            try
            {
                if (d.DriveType != DriveType.Fixed || !d.IsReady) continue;
                string c = Path.Combine(d.RootDirectory.FullName, NomePasta);
                if (Directory.Exists(c) && !EhReparsePoint(c) && DonoEhUsuarioAtual(c) && File.Exists(Path.Combine(c, ".instalado")))
                    return c;
            }
            catch { }
        }
        return null;
    }

    public static string EscolhePasta(string origem)
    {
        string existente = PastaInstalada();
        if (existente != null) return existente;
        if (File.Exists(Path.Combine(origem, ".instalado"))) return origem;

        string local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), NomePasta);
        var sistema = new DriveInfo(Path.GetPathRoot(local));
        if (sistema.AvailableFreeSpace >= EspacoMinimoBytes) return local;
        var maior = DriveInfo.GetDrives()
            .Where(d => { try { return d.DriveType == DriveType.Fixed && d.IsReady; } catch { return false; } })
            .OrderByDescending(d => d.AvailableFreeSpace).FirstOrDefault();
        if (maior == null || maior.AvailableFreeSpace < EspacoMinimoBytes)
            throw new IOException("nenhum disco tem os 15 GB livres que o Axon precisa. Libere espaço e abra de novo.");
        return string.Equals(maior.RootDirectory.FullName, sistema.RootDirectory.FullName, StringComparison.OrdinalIgnoreCase)
            ? local : Path.Combine(maior.RootDirectory.FullName, NomePasta);
    }

    public static void Copia(string origem, string destino, Action<int> progresso)
    {
        GarantePastaSegura(destino);
        var arquivos = Directory.GetFiles(origem, "*", SearchOption.AllDirectories)
            .Where(f => !Rel(origem, f).StartsWith(@"sistema\", StringComparison.OrdinalIgnoreCase) &&
                        !Rel(origem, f).StartsWith(@"logs\", StringComparison.OrdinalIgnoreCase))
            .ToList();
        long total = arquivos.Sum(f => new FileInfo(f).Length);
        var livre = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(destino)));
        if (livre.AvailableFreeSpace < total + 8L * 1024 * 1024 * 1024)
            throw new IOException("pouco espaço em " + livre.Name + " para instalar (precisa de uns 12 GB livres).");
        long feito = 0;
        var buffer = new byte[4 << 20];
        foreach (var f in arquivos)
        {
            string rel = Rel(origem, f);
            string alvo = Path.Combine(destino, rel);
            string dirAlvo = Path.GetDirectoryName(alvo);
            var fi = new FileInfo(f);
            Directory.CreateDirectory(dirAlvo);
            if (EhReparsePoint(dirAlvo) || EhReparsePoint(alvo))
                throw new IOException("link simbólico/junção inesperado no destino: " + alvo);
            bool doDono = DoDono.Any(d => d.Equals(rel, StringComparison.OrdinalIgnoreCase));
            bool ehScript = rel.StartsWith(@"scripts\", StringComparison.OrdinalIgnoreCase) ||
                            rel.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) ||
                            rel.EndsWith(".exe", StringComparison.OrdinalIgnoreCase);
            var ai = new FileInfo(alvo);
            if ((doDono && ai.Exists) || (!ehScript && ai.Exists && ai.Length == fi.Length && Sha256Arquivo(alvo) == Sha256Arquivo(f)))
            {
                feito += fi.Length;
                progresso((int)(feito * 100 / Math.Max(1, total)));
                continue;
            }
            string tmp = alvo + ".copiando";
            if (EhReparsePoint(tmp))
                throw new IOException("arquivo temporário inseguro (link simbólico): " + tmp);
            using (var i = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var o = new FileStream(tmp, FileMode.Create, FileAccess.Write))
            {
                int n;
                while ((n = i.Read(buffer, 0, buffer.Length)) > 0)
                {
                    o.Write(buffer, 0, n);
                    feito += n;
                    progresso((int)(feito * 100 / Math.Max(1, total)));
                }
            }
            File.SetLastWriteTimeUtc(tmp, fi.LastWriteTimeUtc);
            if (File.Exists(alvo))
            {
                if (EhReparsePoint(alvo)) throw new IOException("destino alterado para link simbólico: " + alvo);
                File.Delete(alvo);
            }
            File.Move(tmp, alvo);
        }
    }

    private static string Rel(string raiz, string arquivo)
    {
        return arquivo.Substring(raiz.TrimEnd('\\').Length + 1);
    }

    public static void MarcaInstalado(string pasta)
    {
        try { File.WriteAllText(Path.Combine(pasta, ".instalado"), DateTime.Now.ToString("s")); } catch { }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool DeleteFile(string nome);

    /// <summary>Tira a "marca da internet" (Zone.Identifier) sem seguir symlinks/juncoes.</summary>
    public static void TiraMarcaDaInternet(string pasta)
    {
        try
        {
            if (EhReparsePoint(pasta)) return;
            var pilha = new Stack<string>();
            pilha.Push(pasta);
            while (pilha.Count > 0)
            {
                string atual = pilha.Pop();
                foreach (string f in Directory.GetFiles(atual))
                {
                    if (!EhReparsePoint(f)) DeleteFile(f + ":Zone.Identifier");
                }
                foreach (string sub in Directory.GetDirectories(atual))
                {
                    string nome = Path.GetFileName(sub);
                    if (string.Equals(nome, "sistema", StringComparison.OrdinalIgnoreCase)) continue;
                    if (!EhReparsePoint(sub)) pilha.Push(sub);
                }
            }
        }
        catch { }
    }

    public static void CriaAtalhos(string pasta, Action<string> log)
    {
        string exe = Path.Combine(pasta, "Axon Servidor.exe");
        string icone = Path.Combine(pasta, "axon.ico");
        if (!File.Exists(icone)) icone = exe;
        string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        string menu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Axon Servidor");
        try { Directory.CreateDirectory(menu); } catch { }
        foreach (var lugar in new[] { desktop, menu })
        {
            Atalho(Path.Combine(lugar, "Axon Servidor.lnk"), exe, "", pasta, icone, "Liga o servidor Axon e mostra o link para os amigos", log);
            Atalho(Path.Combine(lugar, "Axon - Painel Admin.lnk"), exe, "--painel", pasta, icone, "Abre o painel admin do seu servidor Axon", log);
        }
        Atalho(Path.Combine(desktop, "Desligar Axon Servidor.lnk"), exe, "--desligar", pasta, icone, "Desliga o servidor Axon", log);
        Atalho(Path.Combine(menu, "Desligar Axon Servidor.lnk"), exe, "--desligar", pasta, icone, "Desliga o servidor Axon", log);
        Atalho(Path.Combine(menu, "Atualizar Axon Servidor.lnk"), exe, "--atualizar", pasta, icone, "Verifica e instala atualizações do Axon Servidor", log);
        Atalho(Path.Combine(menu, "Zerar Axon (apaga tudo).lnk"), Path.Combine(pasta, "Zerar Axon.cmd"), "", pasta, icone,
               "Apaga contas, mensagens e arquivos e volta o Axon ao zero", log);
        Atalho(Path.Combine(menu, "Pasta do Axon Servidor.lnk"), pasta, "", pasta, icone, "Abre a pasta do Axon Servidor", log);
    }

    private static void Atalho(string lnk, string alvo, string argumentos, string pasta, string icone, string descricao, Action<string> log)
    {
        try
        {
            Type tipo = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(tipo);
            object atalho = tipo.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
            Type t = atalho.GetType();
            t.InvokeMember("TargetPath", BindingFlags.SetProperty, null, atalho, new object[] { alvo });
            t.InvokeMember("Arguments", BindingFlags.SetProperty, null, atalho, new object[] { argumentos });
            t.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, atalho, new object[] { pasta });
            t.InvokeMember("Description", BindingFlags.SetProperty, null, atalho, new object[] { descricao });
            t.InvokeMember("IconLocation", BindingFlags.SetProperty, null, atalho, new object[] { icone + ",0" });
            t.InvokeMember("Save", BindingFlags.InvokeMethod, null, atalho, null);
            Marshal.FinalReleaseComObject(atalho);
            Marshal.FinalReleaseComObject(shell);
        }
        catch (Exception e)
        {
            log("(não consegui criar o atalho " + Path.GetFileName(lnk) + ": " + e.Message + ")");
        }
    }

    public static string UrlDoPainel(string pasta)
    {
        try
        {
            string acessos = Path.Combine(pasta, "ACESSOS.txt");
            if (!File.Exists(acessos)) return null;
            var m = Regex.Match(File.ReadAllText(acessos), @"http://127\.0\.0\.1:\d+/#t=[A-Za-z0-9]+");
            return m.Success ? m.Value : null;
        }
        catch { return null; }
    }

    public static int PortaDaUrl(string url, int padrao)
    {
        if (string.IsNullOrEmpty(url)) return padrao;
        var m = Regex.Match(url, @"127\.0\.0\.1:(\d+)");
        int p;
        if (m.Success && int.TryParse(m.Groups[1].Value, out p) && p > 0 && p < 65536) return p;
        return padrao;
    }

    public static string LinkDoServidor(string pasta)
    {
        try
        {
            string acessos = Path.Combine(pasta, "ACESSOS.txt");
            if (!File.Exists(acessos)) return null;
            string[] linhas = File.ReadAllLines(acessos, Encoding.UTF8);
            string local = null;
            foreach (string linha in linhas)
            {
                if (linha.IndexOf("/register?invite=", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                var mPub = Regex.Match(linha, @"https://[A-Za-z0-9._-]+(?::\d+)?");
                if (mPub.Success) return mPub.Value;
                if (local == null)
                {
                    var mLoc = Regex.Match(linha, @"http://localhost:\d+");
                    if (mLoc.Success) local = mLoc.Value;
                }
            }
            return local;
        }
        catch { return null; }
    }

    public static string LinkDeConvite(string pasta)
    {
        try
        {
            string acessos = Path.Combine(pasta, "ACESSOS.txt");
            if (!File.Exists(acessos)) return null;
            var m = Regex.Match(File.ReadAllText(acessos, Encoding.UTF8), @"https?://[^\s]+/register\?invite=[A-Za-z0-9_-]+");
            return m.Success ? m.Value : null;
        }
        catch { return null; }
    }

    public static bool PortaAberta(int porta)
    {
        try
        {
            using (var c = new TcpClient())
            {
                var r = c.BeginConnect("127.0.0.1", porta, null, null);
                bool ok = r.AsyncWaitHandle.WaitOne(800) && c.Connected;
                if (ok) c.EndConnect(r);
                return ok;
            }
        }
        catch { return false; }
    }

    public static void AbreNavegador(string url)
    {
        if (!UrlSiteValida(url)) return;
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
        catch
        {
            try
            {
                string exp = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe");
                if (File.Exists(exp)) Process.Start(new ProcessStartInfo(exp, "\"" + url + "\"") { UseShellExecute = false });
            }
            catch { }
        }
    }

    public static void SalvaLog(string pasta, string texto)
    {
        try
        {
            string dir = Path.Combine(pasta, "logs");
            Directory.CreateDirectory(dir);
            if (EhReparsePoint(dir)) return;
            string alvo = Path.Combine(dir, "ultimo-inicio.log");
            if (EhReparsePoint(alvo)) return;
            File.WriteAllText(alvo, RedigeSegredos(texto), Encoding.UTF8);
        }
        catch { }
    }
}
